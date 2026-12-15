<?php
// Render a single saved snapshot with the site's own template. No post, attachment or publication is created.
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

final class PN_Article_Preview {
	public static function routes() {
		register_rest_route(
			'publishing-network/v1',
			'/preview',
			array(
				'methods'             => 'POST',
				'permission_callback' => static function () {
					return current_user_can( 'edit_posts' );
				},
				'callback'            => array( self::class, 'prepare' ),
			)
		);
	}

	public static function prepare( $request ) {
		$data = $request->get_json_params();
		if ( ! is_string( $data['title'] ?? null ) || ! is_string( $data['content'] ?? null )
			|| ! is_string( $data['excerpt'] ?? null ) || strlen( $data['content'] ) > 1500000 ) {
			return new WP_Error( 'pn_preview_invalid', 'Invalid preview content.', array( 'status' => 400 ) );
		}
		$image = null;
		if ( isset( $data['image'] ) ) {
			$raw = $data['image'];
			$url = esc_url_raw( $raw['src'] ?? '', array( 'https', 'http' ) );
			if ( ! $url ) {
				return new WP_Error( 'pn_preview_image', 'Invalid preview image.', array( 'status' => 400 ) );
			}
			$point = $raw['position'] ?? null;
			if ( null !== $point ) {
				foreach ( array( 'x', 'y' ) as $axis ) {
					if ( ! is_int( $point[ $axis ] ?? null ) || $point[ $axis ] < 0 || $point[ $axis ] > 100 ) {
						return new WP_Error( 'pn_preview_point', 'Invalid image position.', array( 'status' => 400 ) );
					}
				}
			}
			$image = array(
				'src'      => $url,
				'alt'      => sanitize_text_field( $raw['alt'] ?? '' ),
				'caption'  => sanitize_text_field( $raw['caption'] ?? '' ),
				'position' => $point ? $point['x'] . ',' . $point['y'] : '',
			);
		}
		// A preview must not execute editor-supplied blocks or shortcodes under the viewer's identity.
		$html = preg_replace( '/<!--.*?-->/s', '', $data['content'] );
		$snapshot = array(
			'title'    => sanitize_text_field( $data['title'] ),
			'content'  => str_replace( '[', '&#91;', wp_kses_post( $html ) ),
			'excerpt'  => sanitize_textarea_field( $data['excerpt'] ),
			'image'    => $image,
			'category' => absint( $data['category'] ?? 0 ),
			'author'   => get_current_user_id(),
			'expires'  => time() + 300,
		);
		$token = bin2hex( random_bytes( 32 ) );
		if ( ! set_transient( 'pn_preview_' . hash( 'sha256', $token ), $snapshot, 300 ) ) {
			return new WP_Error( 'pn_preview_unavailable', 'Could not prepare preview.', array( 'status' => 503 ) );
		}
		$response = new WP_REST_Response( array( 'token' => $token ) );
		$response->header( 'Cache-Control', 'private, no-store' );
		return $response;
	}

	public static function open( $wp ) {
		if ( '1' !== ( $_GET['pn_preview'] ?? '' ) ) {
			return;
		}
		if ( ! defined( 'DONOTCACHEPAGE' ) ) {
			define( 'DONOTCACHEPAGE', true );
		}
		nocache_headers();
		header( 'X-Robots-Tag: noindex, nofollow, noarchive' );
		header( 'Referrer-Policy: no-referrer' );
		$token = $_POST['pn_token'] ?? '';
		if ( 'POST' !== $_SERVER['REQUEST_METHOD'] || ! is_string( $token ) || ! preg_match( '/^[a-f0-9]{64}$/D', $token ) ) {
			wp_die( 'Open this preview from the dashboard.', '', array( 'response' => 403 ) );
		}
		$key = 'pn_preview_' . hash( 'sha256', $token );
		$data = get_transient( $key );
		if ( ! $data || ! delete_transient( $key ) || $data['expires'] <= time() ) {
			wp_die( 'Preview expired. Open a new preview from the dashboard.', '', array( 'response' => 410 ) );
		}
		self::render( $wp, $data );
	}

	// Core blocks look up both the post and attachment by numeric ID. Keep them local to this request.
	private static function virtual_post( $fields ) {
		$id = wp_rand( 1000000000, 2000000000 );
		$post = new WP_Post( (object) array_merge( array(
			'ID'                => $id,
			'filter'            => 'raw',
			'post_date'         => current_time( 'mysql' ),
			'post_modified'     => current_time( 'mysql' ),
			'post_date_gmt'     => current_time( 'mysql', true ),
			'post_modified_gmt' => current_time( 'mysql', true ),
			'comment_status'    => 'closed',
			'ping_status'       => 'closed',
		), $fields ) );
		if ( get_post( $id ) || ! wp_cache_add( $id, $post, 'posts', 60 ) ) {
			wp_die( 'Please open a fresh preview.', '', array( 'response' => 503 ) );
		}
		add_action( 'shutdown', static function () use ( $id ) {
			wp_cache_delete( $id, 'posts' );
		} );
		return $post;
	}

	private static function render( $wp, $data ) {
		wp_cache_add_non_persistent_groups( array( 'posts', 'post_meta' ) );
		$post = self::virtual_post( array(
			'post_type'    => 'post',
			'post_status'  => 'draft',
			'post_author'  => $data['author'],
			'post_title'   => $data['title'],
			'post_content' => $data['content'],
			'post_excerpt' => $data['excerpt'],
		) );
		// Replace only the main loop after core's database visibility checks. Other queries stay untouched.
		$wp->query_vars = array( 'p' => $post->ID, 'post_type' => 'post', 'preview' => 'true', 'cache_results' => false );
		add_filter( 'posts_pre_query', static function ( $posts, $query ) {
			return $query->is_main_query() ? array() : $posts;
		}, 10, 2 );
		add_filter( 'the_posts', static function ( $posts, $query ) use ( $post ) {
			return $query->is_main_query() ? array( $post ) : $posts;
		}, 99, 2 );
		add_filter( 'redirect_canonical', '__return_false' );
		add_filter( 'show_admin_bar', '__return_false' );
		add_filter( 'wp_headers', static function ( $headers ) {
			return array_merge( $headers, array( 'Cache-Control' => 'private, no-store, max-age=0', 'X-Robots-Tag' => 'noindex, nofollow, noarchive' ) );
		} );
		if ( $data['category'] ) {
			add_filter( 'get_the_terms', static function ( $terms, $id, $taxonomy ) use ( $post, $data ) {
				if ( $id === $post->ID && 'category' === $taxonomy ) {
					$category = get_term( $data['category'], 'category' );
					return $category instanceof WP_Term ? array( $category ) : array();
				}
				return $terms;
			}, 10, 3 );
		}
		if ( $data['image'] ) {
			self::image( $post, $data['image'] );
		}
	}

	private static function image( $post, $image ) {
		$photo = self::virtual_post( array(
			'post_type'      => 'attachment',
			'post_status'    => 'inherit',
			'post_parent'    => $post->ID,
			'post_mime_type' => 'image/jpeg',
			'post_excerpt'   => $image['caption'],
			'guid'           => $image['src'],
		) );
		// Use the same position filter and WordPress thumbnail markup as a normal article.
		add_filter( 'get_post_metadata', static function ( $value, $id, $key ) use ( $post, $photo, $image ) {
			if ( $id === $post->ID && '_thumbnail_id' === $key ) {
				return $photo->ID;
			}
			if ( $id === $post->ID && PN_POSITION_META === $key && $image['position'] ) {
				return $photo->ID . ':' . $image['position'];
			}
			if ( $id === $photo->ID && '_wp_attachment_image_alt' === $key ) {
				return $image['alt'];
			}
			return $value;
		}, 10, 3 );
		add_filter( 'image_downsize', static function ( $result, $id ) use ( $photo, $image ) {
			return $id === $photo->ID ? array( $image['src'], 0, 0, false ) : $result;
		}, 10, 2 );
		add_filter( 'wp_get_attachment_image_attributes', static function ( $attr, $attachment ) use ( $photo ) {
			if ( $attachment->ID === $photo->ID ) {
				unset( $attr['width'], $attr['height'] );
			}
			return $attr;
		}, 10, 2 );
	}
}

add_action( 'rest_api_init', array( PN_Article_Preview::class, 'routes' ) );
add_action( 'parse_request', array( PN_Article_Preview::class, 'open' ), 1 );
